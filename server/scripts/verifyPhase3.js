const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-backend-verify-"));
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.AI_PROVIDER = "apimart";
  const apimartProvider = require("../providers/apimartProvider");
const mockProvider = require("./testImageGenerationFixture");
  apimartProvider.generate = mockProvider.generate;

  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");
  const historyService = require("../services/historyService");
  const revisionBatchService = require("../services/revisionBatchService");
  const versionService = require("../services/versionService");
  const actor = { id: "phase3-user", role: "designer" };

  const task = await taskService.createTask({
    title: "Phase 3 verification task",
    productName: "Demo Product",
    workflowType: "single",
    imageTypes: ["main"],
    brief: {
      promptText: "Create a clean demo image"
    }
  }, actor);

  await fs.mkdir(path.join(process.env.STORAGE_DIR, "uploads"), { recursive: true });
  await fs.writeFile(path.join(process.env.STORAGE_DIR, "uploads", "reference.png"), "reference");
  const asset = await assetService.createAsset(task.id, {
    type: "reference_layout",
    fileName: "reference.png",
    mimeType: "image/png",
    size: 10,
    url: "/uploads/reference.png"
  }, { actor });

  const generation = await generationService.createGenerationJob(task.id, {
    inputAssetIds: [asset.id],
    imageType: "main",
    requestedCount: 1,
    prompt: {
      userPrompt: "Create a clean demo image"
    },
    modelConfig: {
      provider: "apimart",
      model: "gemini-3-pro-image-preview-official"
    }
  }, actor);

  generationRunner.enqueueGenerationJob(generation.job.id);
  let generatedDetail;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const detail = await generationService.getGenerationJob(generation.job.id, actor);
    if (detail.job.status === "succeeded") {
      generatedDetail = detail;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const firstVersion = generatedDetail?.versions[0];
  if (!firstVersion) {
    throw new Error("Expected generation to create a version");
  }

  const reviewResult = await versionService.createReview(firstVersion.id, {
    decision: "minor_revision",
    note: "Need softer background",
    checks: [
      { key: "layout_quality", passed: false, note: "Background is too strong" }
    ]
  }, actor);

  if (reviewResult.review.decision !== "minor_revision") {
    throw new Error("Expected review decision to be saved");
  }

  const revisionResult = await revisionBatchService.createRevisionBatch({
    versionIds: [firstVersion.id],
    instruction: "Make the background softer",
    targetScopes: ["background"]
  }, actor);
  revisionResult.jobs.forEach((job) => generationRunner.enqueueGenerationJob(job.id));
  let revisedDetail;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const detail = await generationService.getGenerationJob(revisionResult.jobs[0].id, actor);
    if (detail.job.status === "succeeded") {
      revisedDetail = detail;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  if (!revisedDetail?.versions[0]?.id) {
    throw new Error("Expected revision to create a result version");
  }

  await versionService.selectVersion(revisedDetail.versions[0].id, actor);
  const history = await historyService.listHistory({}, actor);
  const historyVersionIds = new Set(history.map((item) => item.versionId));
  if (
    history.length !== 2
    || !historyVersionIds.has(firstVersion.id)
    || !historyVersionIds.has(revisedDetail.versions[0].id)
  ) {
    throw new Error("Expected original and revised generated versions to be saved in history");
  }

  console.log(JSON.stringify({
    ok: true,
    storageDir: process.env.STORAGE_DIR,
    taskId: task.id,
    originalVersionId: firstVersion.id,
    reviewId: reviewResult.review.id,
    revisionId: revisionResult.items[0].revisionId,
    resultVersionId: revisedDetail.versions[0].id,
    historyItems: history.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
