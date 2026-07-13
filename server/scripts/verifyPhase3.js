const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-backend-verify-"));
  process.env.AI_PROVIDER = "mock";

  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationService = require("../services/generationService");
  const historyService = require("../services/historyService");
  const versionService = require("../services/versionService");

  const task = await taskService.createTask({
    title: "Phase 3 verification task",
    productName: "Demo Product",
    workflowType: "single",
    imageTypes: ["main"],
    brief: {
      promptText: "Create a clean demo image"
    }
  });

  const asset = await assetService.createAsset(task.id, {
    type: "reference_layout",
    fileName: "reference.png",
    mimeType: "image/png",
    size: 10,
    url: "/uploads/reference.png"
  });

  const generation = await generationService.createGenerationJob(task.id, {
    inputAssetIds: [asset.id],
    imageType: "main",
    requestedCount: 1,
    prompt: {
      userPrompt: "Create a clean demo image"
    },
    modelConfig: {
      provider: "mock"
    }
  });

  const firstVersion = generation.versions[0];
  if (!firstVersion) {
    throw new Error("Expected generation to create a version");
  }

  const reviewResult = await versionService.createReview(firstVersion.id, {
    decision: "minor_revision",
    note: "Need softer background",
    checks: [
      { key: "layout_quality", passed: false, note: "Background is too strong" }
    ]
  });

  if (reviewResult.review.decision !== "minor_revision") {
    throw new Error("Expected review decision to be saved");
  }

  const revisionResult = await versionService.createRevision(firstVersion.id, {
    instruction: "Make the background softer",
    targetScopes: ["background"],
    requestedCount: 1
  });

  if (!revisionResult.revision.resultVersionId) {
    throw new Error("Expected revision to create a result version");
  }

  const history = await historyService.listHistory();
  if (history.length !== 2) {
    throw new Error(`Expected 2 history items, got ${history.length}`);
  }

  console.log(JSON.stringify({
    ok: true,
    storageDir: process.env.STORAGE_DIR,
    taskId: task.id,
    originalVersionId: firstVersion.id,
    reviewId: reviewResult.review.id,
    revisionId: revisionResult.revision.id,
    resultVersionId: revisionResult.revision.resultVersionId,
    historyItems: history.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
