const fs = require("fs/promises");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";
process.env.AI_PROVIDER = "mock";
process.env.MOCK_GENERATION_DELAY_MS = "20";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectCode(operation, code, message) {
  try {
    await operation();
  } catch (error) {
    expect(error.code === code, `${message}: expected ${code}, received ${error.code || error.message}`);
    return;
  }
  throw new Error(`${message}: expected ${code}`);
}

async function waitForJobs(generationService, jobIds, actor, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const details = await Promise.all(jobIds.map((id) => generationService.getGenerationJob(id, actor)));
    if (details.every(({ job }) => ["succeeded", "partial_failed", "failed"].includes(job.status))) return details;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for revision jobs");
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-revision-batches-"));
  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  process.env.TOS_API_KEY = "test-tos-key";
  const uploadsDir = path.join(process.env.STORAGE_DIR, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await Promise.all([
    "product.png",
    "reference.png",
    "source.png",
    "apple.png",
    "operator-source.png"
  ].map((fileName) => fs.writeFile(path.join(uploadsDir, fileName), "fixture")));
  const apimartProvider = require("../providers/apimartProvider");
  const mockProvider = require("../providers/mockProvider");
  apimartProvider.generate = mockProvider.generate;
  const taskService = require("../services/taskService");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");
  const revisionBatchService = require("../services/revisionBatchService");
  const versionService = require("../services/versionService");
  const assetService = require("../services/assetService");
  const precisionWorkflowService = require("../services/precisionWorkflowService");
  const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const actor = { id: "designer-1", role: "designer" };

  const workspaceSubmissionId = "6c1f96f8-7280-4fe1-9569-cafb25af7ac4";
  const task = await taskService.createTask({
    clientSubmissionId: workspaceSubmissionId,
    title: "Revision suite",
    workflowType: "suite",
    imageTypes: ["main"]
  }, actor);
  const productAsset = await assetService.createAsset(task.id, { type: "product_white_bg", fileName: "product.png", mimeType: "image/png", size: 1, url: "/uploads/product.png" }, { actor });
  const referenceAsset = await assetService.createAsset(task.id, { type: "reference_layout", fileName: "reference.png", mimeType: "image/png", size: 1, url: "/uploads/reference.png" }, { actor });
  const originalJob = await generationService.createGenerationJob(task.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Create three originals" },
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
    idempotencyKey: `${workspaceSubmissionId}:generation:suite`
  }, actor);
  generationRunner.enqueueGenerationJob(originalJob.job.id);
  const [originalDetail] = await waitForJobs(generationService, [originalJob.job.id], actor);
  const originalIds = originalDetail.versions.map((version) => version.id);
  const originalAssetIds = originalDetail.versions.map((version) => version.assetId);

  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs.map((job) => job.id === originalJob.job.id
      ? { ...job, modelConfig: { provider: "tos", model: "tos:gpt-image-2" } }
      : job)
  }));
  const providerInheritedBatch = await revisionBatchService.createRevisionBatch({
    versionIds: [originalIds[0]],
    instruction: "Keep the selected image composition"
  }, actor);
  expect(
    providerInheritedBatch.jobs[0].modelConfig?.provider === "tos"
      && providerInheritedBatch.jobs[0].modelConfig?.model === "tos:gpt-image-2",
    "A suite revision must inherit the provider and model used by its original generation"
  );
  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs
      .filter((job) => !providerInheritedBatch.jobs.some((created) => created.id === job.id))
      .map((job) => job.id === originalJob.job.id
        ? { ...job, modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" } }
        : job),
    revisionRequests: db.revisionRequests.filter((request) => !providerInheritedBatch.items.some((item) => item.revisionId === request.id)),
    revisionBatches: db.revisionBatches.filter((savedBatch) => savedBatch.id !== providerInheritedBatch.batch.id)
  }));

  const batch = await revisionBatchService.createRevisionBatch({
    versionIds: originalIds,
    instruction: "Reduce the background highlight",
    targetScopes: ["background"]
  }, actor);
  expect(batch.jobs.length === 3, "Three selected images should create three independent jobs");
  expect(batch.jobs.every((job, index) => (
    job.idempotencyKey === `revision-batch:${batch.batch.id}:version:${originalIds[index]}`
  )), "Every workspace suite revision should persist its batch/version idempotency key");
  expect(new Set(batch.jobs.map((job) => job.idempotencyKey)).size === batch.jobs.length,
    "Every selected suite image should receive a unique revision idempotency key");
  expect(batch.jobs.every((job) => job.revisionBudgetMs === 600000 && !job.revisionDeadlineAt), "Every suite revision Job gets a persisted ten-minute execution budget without counting queue time");
  expect(new Set(batch.items.map((item) => item.originalVersionId)).size === 3, "Every item should retain its own original version");
  expect(batch.items.every((item) => !("parentVersionId" in item)), "Public batch items should not expose internal parent terminology");
  batch.jobs.forEach((job, index) => {
    expect(job.inputAssetIds[0] === originalAssetIds[index], "Each revision must send its selected generated image first");
    expect(
      job.assetRoles?.sourceImageId === originalAssetIds[index],
      "Each suite revision must identify its selected generated image as the source"
    );
    expect(
      job.prompt.systemInstruction?.includes("Image 1 is the current generated image and the sole revision baseline"),
      "Each revision must tell the provider that the selected generated image is the sole revision baseline"
    );
    expect(job.inputAssetIds.includes(productAsset.id), "Each revision must retain the task product reference");
    expect(job.inputAssetIds.includes(referenceAsset.id), "Each revision must retain the task style reference");
    expect(job.inputAssetIds.length === 3, "Each revision must contain one target image and two base references");
    const otherTargets = originalAssetIds.filter((assetId) => assetId !== originalAssetIds[index]);
    expect(otherTargets.every((assetId) => !job.inputAssetIds.includes(assetId)), "A revision must not receive another selected target image");
  });
  batch.jobs.forEach((job) => generationRunner.enqueueGenerationJob(job.id));
  const completed = await waitForJobs(generationService, batch.jobs.map((job) => job.id), actor);
  const newVersions = completed.flatMap((detail) => detail.versions);
  expect(newVersions.length === 3, "Every selected original should create one new version");
  expect(newVersions.every((version) => version.versionNumber === 2), "Every original V1 should receive an independent V2");
  const followUp = await revisionBatchService.createRevisionBatch({
    versionIds: [newVersions[0].id],
    instruction: "Reduce the highlight again"
  }, actor);
  expect(followUp.jobs[0].inputAssetIds[0] === newVersions[0].assetId, "A later revision must edit the currently selected version");
  expect(
    followUp.jobs[0].idempotencyKey === `revision-batch:${followUp.batch.id}:version:${newVersions[0].id}`,
    "A follow-up suite revision should bind its key to the new batch and selected V2"
  );
  expect(followUp.jobs[0].idempotencyKey !== batch.jobs[0].idempotencyKey,
    "A follow-up suite revision should not reuse the V1 revision key");
  const selectiveFollowUp = await revisionBatchService.createRevisionBatch({
    versionIds: [newVersions[1].id],
    instruction: "Keep only the product identity reference",
    referenceAssetIds: [productAsset.id]
  }, actor);
  expect(selectiveFollowUp.jobs[0].inputAssetIds.includes(productAsset.id),
    "An explicitly retained fixed reference remains in a conversation revision");
  expect(!selectiveFollowUp.jobs[0].inputAssetIds.includes(referenceAsset.id),
    "An explicitly removed fixed reference is omitted from a conversation revision");
  const localizedRegion = { x: 0.12, y: 0.2, width: 0.31, height: 0.26 };
  const localizedFollowUp = await revisionBatchService.createRevisionBatch({
    versionIds: [newVersions[2].id],
    instruction: "Remove the label in this selected area",
    targetScopes: ["localized_region"],
    editRegion: localizedRegion
  }, actor);
  expect(JSON.stringify(localizedFollowUp.jobs[0].editRegion) === JSON.stringify(localizedRegion),
    "A conversational localized revision must persist its normalized region on the generation job");
  expect(localizedFollowUp.jobs[0].prompt.systemInstruction.includes("normalized image region"),
    "A conversational localized revision must explain the semantic selection to the image model");
  const localizedStoredRequest = (await readDatabase()).revisionRequests.find((item) => item.batchId === localizedFollowUp.batch.id);
  expect(JSON.stringify(localizedStoredRequest.editRegion) === JSON.stringify(localizedRegion),
    "A conversational localized revision must persist the annotation region for task history");
  generationRunner.enqueueGenerationJob(followUp.jobs[0].id);
  const [followUpDetail] = await waitForJobs(generationService, [followUp.jobs[0].id], actor);
  expect(followUpDetail.versions[0].versionNumber === 3,
    "A second workspace suite modification should complete as V3");
  const historicalBranch = await revisionBatchService.createRevisionBatch({
    versionIds: [originalIds[0]],
    instruction: "Create a new branch from the first V1"
  }, actor);
  expect(historicalBranch.jobs[0].versionNumber === 4,
    "Branching again from an older version must use the next free label in that image lineage instead of creating a duplicate V2");

  const reopened = await taskService.getTaskDetail(task.id, actor);
  expect(originalIds.every((id) => reopened.versions.some((version) => version.id === id)), "Original versions must remain stored");
  expect(reopened.revisionRequests.some((item) => (
    item.resultVersionId === followUpDetail.versions[0].id
      && item.instruction === "Reduce the highlight again"
      && item.versionId === newVersions[0].id
  )), "Task detail must return persisted revision instructions and their source/result version links");
  const stored = await readDatabase();
  expect(stored.revisionBatches.find((item) => item.id === batch.batch.id)?.status === "done", "Revision batch should finish after all independent jobs succeed");
  expect(stored.revisionRequests.filter((item) => item.batchId === batch.batch.id).every((item) => item.status === "done" && item.resultVersionId), "Every revision request should point to its new version");
  const adopted = await versionService.selectVersion(newVersions[0].id, actor);
  expect(adopted.version.isSelected === true, "A new version should be markable as adopted");
  const adoptedDetail = await taskService.getTaskDetail(task.id, actor);
  expect(adoptedDetail.versions.find((version) => version.id === newVersions[0].id)?.isSelected, "Adoption should persist when reopening the task");

  const precisionTask = await taskService.createTask({
    title: "Precision revision", workflowType: "precision", imageTypes: ["main"]
  }, actor);
  const precisionItem = await precisionWorkflowService.createPrecisionItem(precisionTask.id, {
    title: "Apple replacement", imageType: "main", outputSize: "1500x1500",
    productionGoal: "Replace only the apple", operationType: "object_replacement"
  }, actor);
  const precisionSource = await assetService.createAsset(precisionTask.id, {
    type: "source_image", fileName: "source.png", url: "/uploads/source.png",
    metadata: { precisionItemId: precisionItem.id }
  }, { actor });
  const precisionVersion = await precisionWorkflowService.registerSourceVersion(precisionItem.id, {
    assetId: precisionSource.id, title: "Source V1"
  }, actor);
  const appleReference = await assetService.createAsset(precisionTask.id, {
    type: "replacement_reference", fileName: "apple.png", url: "/uploads/apple.png",
    metadata: { precisionItemId: precisionItem.id }
  }, { actor });
  const precisionBatch = await revisionBatchService.createRevisionBatch({
    versionIds: [precisionVersion.id],
    instruction: "Replace only the apple",
    targetScopes: ["apple"],
    referenceAssetIds: [appleReference.id],
    lockedElements: ["model", "face", "pose", "background"],
    allowedChanges: ["apple", "apple edge", "apple lighting"],
    editRegion: { x: 0.58, y: 0.38, width: 0.24, height: 0.31 }
  }, actor);
  expect(precisionBatch.jobs[0].modelConfig.model === "wan2.7-image",
    "Precision revisions without a model override persist the verified deployment model");
  const forgedPrecisionBatch = await revisionBatchService.createRevisionBatch({
      versionIds: [precisionVersion.id],
      instruction: "Replace only the apple",
      targetScopes: ["apple"],
      referenceAssetIds: [appleReference.id],
      lockedElements: ["model", "face", "pose", "background"],
      allowedChanges: ["apple", "apple edge", "apple lighting"],
      editRegion: { x: 0.58, y: 0.38, width: 0.24, height: 0.31 },
      modelConfig: { provider: "apimart", model: "gpt-image-2" }
  }, actor);
  expect(forgedPrecisionBatch.jobs[0].modelConfig.model === "wan2.7-image",
    "Precision revision callers cannot replace the verified deployment exact-edit model");

  const operator = { id: "operator-1", role: "operator" };
  const operatorTask = await taskService.createTask({
    title: "Operator suite revision", workflowType: "suite", imageTypes: ["main"],
    clientSubmissionId: "11111111-1111-4111-8111-111111111111"
  }, operator);
  const operatorJob = await generationService.createGenerationJob(operatorTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Create an operator-owned suite image" },
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
    idempotencyKey: "operator-suite-revision:generation"
  }, operator);
  generationRunner.enqueueGenerationJob(operatorJob.job.id);
  const [operatorOriginal] = await waitForJobs(generationService, [operatorJob.job.id], operator);
  const operatorBatch = await revisionBatchService.createRevisionBatch({
    versionIds: [operatorOriginal.versions[0].id],
    instruction: "Reduce only the product size"
  }, operator);
  expect(operatorBatch.jobs[0].createdBy === operator.id,
    "An operator can revise an image in an owned ordinary suite workspace");

  const operatorPrecisionTask = await taskService.createTask({
    title: "Operator precision boundary", workflowType: "precision", imageTypes: ["main"]
  }, operator);
  const operatorPrecisionItem = await precisionWorkflowService.createPrecisionItem(operatorPrecisionTask.id, {
    title: "Operator strict edit", imageType: "main", outputSize: "1500x1500",
    productionGoal: "Edit only the selected region", operationType: "object_replacement"
  }, operator);
  const operatorPrecisionSource = await assetService.createAsset(operatorPrecisionTask.id, {
    type: "source_image", fileName: "operator-source.png", url: "/uploads/operator-source.png",
    metadata: { precisionItemId: operatorPrecisionItem.id }
  }, { actor: operator });
  const operatorPrecisionVersion = await precisionWorkflowService.registerSourceVersion(operatorPrecisionItem.id, {
    assetId: operatorPrecisionSource.id, title: "Operator Source V1"
  }, operator);
  await expectCode(() => revisionBatchService.createRevisionBatch({
    versionIds: [operatorPrecisionVersion.id],
    instruction: "Edit only the selected region",
    lockedElements: ["background", "layout"],
    allowedChanges: ["selected region"],
    editRegion: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 }
  }, operator), "FORBIDDEN", "Operator access must not broaden into strict precision editing");

  console.log(JSON.stringify({ ok: true, cases: 24 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
