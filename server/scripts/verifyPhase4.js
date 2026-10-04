const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-backend-phase4-"));
  process.env.AI_PROVIDER = "apimart";
  process.env.DEFAULT_ADMIN_EMAIL = "admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "admin123";
  const apimartProvider = require("../providers/apimartProvider");
  const mockProvider = require("./testImageGenerationFixture");
  apimartProvider.generate = mockProvider.generate;

  const { ensureDatabase, getStorageDriverName, readDatabase } = require("../repositories/storageRepository");
  const authService = require("../services/authService");
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");

  await ensureDatabase();
  await authService.ensureDefaultUser();

  const admin = await authService.login({
    email: "admin@example.com",
    password: "admin123"
  });

  const task = await taskService.createTask({
    title: "Phase 4 SQLite auth task",
    productName: "Demo Product",
    workflowType: "single",
    imageTypes: ["main"],
    createdBy: admin.id,
    brief: {
      promptText: "Create a SQLite-backed demo image"
    }
  }, admin);

  await fs.mkdir(path.join(process.env.STORAGE_DIR, "uploads"), { recursive: true });
  await fs.writeFile(path.join(process.env.STORAGE_DIR, "uploads", "reference.png"), "reference");
  const asset = await assetService.createAsset(task.id, {
    type: "reference_layout",
    fileName: "reference.png",
    mimeType: "image/png",
    size: 10,
    url: "/uploads/reference.png",
    createdBy: admin.id
  }, { actor: admin });

  const generation = await generationService.createGenerationJob(task.id, {
    inputAssetIds: [asset.id],
    imageType: "main",
    requestedCount: 1,
    createdBy: admin.id,
    prompt: {
      userPrompt: "Create a SQLite-backed demo image"
    },
    modelConfig: {
      provider: "apimart",
      model: "gemini-3-pro-image-preview-official"
    }
  }, admin);

  generationRunner.enqueueGenerationJob(generation.job.id);
  let completedGeneration;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const detail = await generationService.getGenerationJob(generation.job.id, admin);
    if (detail.job.status === "succeeded") {
      completedGeneration = detail;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!completedGeneration) throw new Error("Expected asynchronous generation to succeed");

  const db = await readDatabase();
  const auditActions = db.auditLogs.map((item) => item.action);

  if (getStorageDriverName() !== "sqlite") {
    throw new Error("Expected sqlite storage driver");
  }

  if (db.users.length !== 1) {
    throw new Error(`Expected one default user, got ${db.users.length}`);
  }

  if (task.createdBy !== admin.id || asset.createdBy !== admin.id || generation.job.createdBy !== admin.id) {
    throw new Error("Expected created records to keep current user id");
  }

  for (const action of ["task.created", "asset.created", "generation.queued", "generation.succeeded"]) {
    if (!auditActions.includes(action)) {
      throw new Error(`Expected audit log action ${action}`);
    }
  }

  console.log(JSON.stringify({
    ok: true,
    storageDriver: getStorageDriverName(),
    storageDir: process.env.STORAGE_DIR,
    userId: admin.id,
    taskId: task.id,
    assetId: asset.id,
    jobId: generation.job.id,
    versionId: completedGeneration.versions[0]?.id,
    auditLogs: db.auditLogs.length
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
