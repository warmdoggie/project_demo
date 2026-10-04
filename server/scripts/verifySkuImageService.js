const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sku-image-service-"));
  process.env.STORAGE_DRIVER = "json";
  process.env.AI_PROVIDER = "apimart";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  const uploadsDir = path.join(process.env.STORAGE_DIR, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await Promise.all([
    "04.png",
    "04.gif",
    "safe.png",
    "latest.png",
    "partial.png",
    "fallback.png"
  ].map((fileName) => fs.writeFile(path.join(uploadsDir, fileName), "fixture")));
  const apimartProvider = require("../providers/apimartProvider");
  const mockProvider = require("./testImageGenerationFixture");
  apimartProvider.generate = mockProvider.generate;
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationRunner = require("../services/generationRunner");
  const generationService = require("../services/generationService");
  const historyService = require("../services/historyService");
  const skuImageService = require("../services/skuImageService");
  const { updateDatabase } = require("../repositories/storageRepository");
  const actor = { id: "designer_1", role: "designer" };
  const otherActor = { id: "designer_2", role: "designer" };

  const task = await taskService.createTask({ title: "04 Watermelon", sku: "04", workflowType: "sku_image", imageTypes: ["sku", "model"] }, actor);
  const asset = await assetService.createAsset(task.id, { type: "product_white_bg", fileName: "04.png", mimeType: "image/png", url: "/uploads/04.png" }, { actor });
  await assert.rejects(
    () => skuImageService.prefillSkuImage(task.id, otherActor),
    (error) => error.status === 404,
    "another workspace cannot prefill a SKU image task"
  );
  const facts = { productType: "唇釉", skuName: "04 Watermelon", colorDescription: "西瓜红", colorValue: "#D7193F", textureType: "水润镜面", notes: "半透明", confirmed: true };
  const userPrompt = "Create a clean SKU image with a watermelon-red translucent swatch.";
  const gifAsset = await assetService.createAsset(task.id, { type: "product_white_bg", fileName: "04.gif", mimeType: "image/gif", url: "/uploads/04.gif" }, { actor });
  await assert.rejects(() => skuImageService.generateSkuImages(task.id, {
    userPrompt, facts, assetIds: [gifAsset.id]
  }, actor), /PNG, JPEG, or WebP/i);
  const originalTask = await taskService.getTaskById(task.id);
  await assert.rejects(() => skuImageService.generateSkuImages(task.id, {
    userPrompt: "   ", facts: { ...facts, skuName: "Rejected SKU" }, assetIds: [asset.id]
  }, actor), /prompt is required/i);
  const rejectedTask = await taskService.getTaskById(task.id);
  assert.deepEqual(
    { title: rejectedTask.title, sku: rejectedTask.sku, brief: rejectedTask.brief },
    { title: originalTask.title, sku: originalTask.sku, brief: originalTask.brief }
  );
  await assert.rejects(() => skuImageService.generateSkuImages(task.id, {
    userPrompt: "", facts: { ...facts, skuName: "Missing Prompt SKU" }, assetIds: [asset.id]
  }, actor), /prompt is required/i);
  const missingFactsTask = await taskService.getTaskById(task.id);
  assert.deepEqual(
    { title: missingFactsTask.title, sku: missingFactsTask.sku, brief: missingFactsTask.brief },
    { title: originalTask.title, sku: originalTask.sku, brief: originalTask.brief }
  );
  const previousProvider = process.env.AI_PROVIDER;
  try {
    process.env.AI_PROVIDER = "apimart";
    const providerDefault = await generationService.createGenerationJob(task.id, {
      inputAssetIds: [asset.id],
      imageType: "sku",
      requestedCount: 2,
      prompt: { userPrompt: "Provider persistence contract" },
      modelConfig: { size: "1:1", quality: "draft" },
      idempotencyKey: "sku-provider-default"
    }, actor);
    assert.equal(providerDefault.job.modelConfig.provider, "apimart");
    assert.equal(providerDefault.job.modelConfig.model, "gpt-image-2.5-flare");
  } finally {
    if (previousProvider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = previousProvider;
  }
  for (const model of ["gemini-3-pro-image-preview-official", "gpt-image-2"]) {
    const created = await generationService.createGenerationJob(task.id, {
      inputAssetIds: [asset.id], imageType: "sku", requestedCount: 1,
      prompt: { userPrompt: `Persist selected ${model}` },
      modelConfig: { provider: "apimart", model }, idempotencyKey: `sku-selected-${model}`
    }, actor);
    assert.equal(created.job.modelConfig.provider, "apimart");
    assert.equal(created.job.modelConfig.model, model, "ordinary jobs persist the selected allowlisted model");
  }
  await assert.rejects(
    () => generationService.createGenerationJob(task.id, {
      inputAssetIds: [asset.id], imageType: "sku", prompt: { userPrompt: "Reject forged provider" },
      modelConfig: { provider: "openai", model: "gpt-image-2" }
    }, actor),
    (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
    "ordinary jobs reject a forged provider before a Provider request is compiled"
  );
  await assert.rejects(
    () => generationService.createGenerationJob(task.id, {
      inputAssetIds: [asset.id], imageType: "sku", prompt: { userPrompt: "Reject unknown model" },
      modelConfig: { provider: "apimart", model: "arbitrary-image-model" }
    }, actor),
    (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
    "ordinary jobs reject models outside the public catalog"
  );
  const started = await skuImageService.generateSkuImages(task.id, {
    userPrompt, facts, repairProductDefects: true, assetIds: [asset.id], kinds: ["texture", "model"], modelConfig: { provider: "apimart", model: "gpt-image-2" }, idempotencyKey: "sku-service-test"
  }, actor);
  assert.deepEqual(started.jobs.map((item) => item.kind), ["texture", "model"]);
  assert.ok(started.jobs.every((item) => item.job.requestedCount === 2));
  assert.ok(started.jobs.every((item) => item.job.modelConfig.model === "gpt-image-2"),
    "SKU generation threads the supplied model into every created job");
  assert.match(started.jobs[0].job.prompt.userPrompt, /watermelon-red translucent swatch/i);
  assert.match(started.jobs[0].job.prompt.userPrompt, /surface dust.*allowed changes/i);
  const persistedTask = await taskService.getTaskById(task.id);
  assert.equal(persistedTask.brief.skuImagePrompt, userPrompt);
  assert.deepEqual(persistedTask.brief.skuImageFacts, facts);
  assert.deepEqual(persistedTask.brief.skuImageOptions, { repairProductDefects: true });

  const safeTask = await taskService.createTask({ title: "Safe retry", workflowType: "sku_image", imageTypes: ["sku"] }, actor);
  const safeAsset = await assetService.createAsset(safeTask.id, {
    type: "product_white_bg", fileName: "safe.png", mimeType: "image/png", url: "/uploads/safe.png"
  }, { actor });
  const safeStarted = await skuImageService.generateSkuImages(safeTask.id, {
    userPrompt: "omit this free text",
    safeSimplified: true,
    facts: {
      productType: "lip gloss",
      skuName: "omit this SKU name",
      colorDescription: "warm red",
      textureType: "glossy liquid",
      notes: "omit these notes"
    },
    assetIds: [safeAsset.id],
    kinds: ["texture"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
    idempotencyKey: "safe-simplified-service"
  }, actor);
  const retryPrompt = safeStarted.jobs[0].job.prompt.userPrompt;
  assert.match(retryPrompt, /omit this free text/i);
  assert.match(retryPrompt, /omit this SKU name/i);
  assert.match(retryPrompt, /omit these notes/i);
  assert.equal(safeStarted.jobs[0].job.requestedCount, 2);
  started.jobs.forEach(({ job }) => generationRunner.enqueueGenerationJob(job.id));

  const details = [];
  for (const { job } of started.jobs) {
    let detail;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      detail = await generationService.getGenerationJob(job.id, actor);
      if (["succeeded", "partial_failed", "failed"].includes(detail.job.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(detail.versions.length, 2);
    assert.ok(detail.versions.every((version) => version.isSaved === true));
    details.push(detail);
  }
  assert.equal((await historyService.listHistory({ workflowType: "sku_image" }, actor)).length, 4);
  const selected = await skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[1].versions[0].id], actor);
  assert.equal(selected.versions.length, 2);
  assert.equal((await historyService.listHistory({ workflowType: "sku_image" }, actor)).length, 4);
  await assert.rejects(() => skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[0].versions[1].id], actor), /one texture/i);

  const latestTask = await taskService.createTask({ title: "Latest texture", workflowType: "sku_image", imageTypes: ["sku"] }, actor);
  const latestAsset = await assetService.createAsset(latestTask.id, { type: "product_white_bg", fileName: "latest.png", mimeType: "image/png", url: "/uploads/latest.png" }, { actor });
  const older = await skuImageService.generateSkuImages(latestTask.id, {
    userPrompt, facts, assetIds: [latestAsset.id], kinds: ["texture"], modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }, idempotencyKey: "older-texture"
  }, actor);
  generationRunner.enqueueGenerationJob(older.jobs[0].job.id);
  let olderDetail;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    olderDetail = await generationService.getGenerationJob(older.jobs[0].job.id, actor);
    if (["succeeded", "partial_failed", "failed"].includes(olderDetail.job.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const newer = await skuImageService.generateSkuImages(latestTask.id, {
    userPrompt, facts, assetIds: [latestAsset.id], kinds: ["texture"], modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }, idempotencyKey: "newer-texture"
  }, actor);
  await assert.rejects(
    () => skuImageService.selectSkuImageResults(latestTask.id, [olderDetail.versions[0].id], actor),
    /latest generation/i
  );
  generationRunner.enqueueGenerationJob(newer.jobs[0].job.id);
  let newerDetail;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    newerDetail = await generationService.getGenerationJob(newer.jobs[0].job.id, actor);
    if (["succeeded", "partial_failed", "failed"].includes(newerDetail.job.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const textureOnly = await skuImageService.selectSkuImageResults(latestTask.id, [newerDetail.versions[0].id], actor);
  assert.equal(textureOnly.versions.length, 1);
  assert.equal(textureOnly.versions[0].imageType, "sku");

  const partialTask = await taskService.createTask({ title: "Partial texture", workflowType: "sku_image", imageTypes: ["sku"] }, actor);
  const partialAsset = await assetService.createAsset(partialTask.id, { type: "product_white_bg", fileName: "partial.png", mimeType: "image/png", url: "/uploads/partial.png" }, { actor });
  const partial = await skuImageService.generateSkuImages(partialTask.id, {
    userPrompt, facts, assetIds: [partialAsset.id], kinds: ["texture"], modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }, idempotencyKey: "partial-texture"
  }, actor);
  generationRunner.enqueueGenerationJob(partial.jobs[0].job.id);
  let partialDetail;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    partialDetail = await generationService.getGenerationJob(partial.jobs[0].job.id, actor);
    if (["succeeded", "partial_failed", "failed"].includes(partialDetail.job.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs.map((job) => job.id === partial.jobs[0].job.id ? { ...job, status: "partial_failed" } : job),
    generatedVersions: db.generatedVersions.filter((version) => version.id !== partialDetail.versions[1].id)
  }));
  assert.equal((await historyService.listHistory({ taskId: partialTask.id }, actor)).length, 1);
  await assert.rejects(
    () => skuImageService.selectSkuImageResults(partialTask.id, [partialDetail.versions[0].id], actor),
    /complete generation group/i
  );

  const fallbackTask = await taskService.createTask({ title: "Existing SKU title", sku: "existing-sku", workflowType: "sku_image", imageTypes: ["sku"] }, actor);
  const fallbackAsset = await assetService.createAsset(fallbackTask.id, { type: "product_white_bg", fileName: "fallback.png", mimeType: "image/png", url: "/uploads/fallback.png" }, { actor });
  const fallbackStarted = await skuImageService.generateSkuImages(fallbackTask.id, {
    userPrompt,
    facts: { colorDescription: "watermelon red" },
    assetIds: [fallbackAsset.id],
    kinds: ["texture"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
    idempotencyKey: "fallback-title"
  }, actor);
  assert.equal(fallbackStarted.task.title, "Existing SKU title");
  assert.equal(fallbackStarted.task.sku, "existing-sku");

  console.log(JSON.stringify({ ok: true, cases: 25 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
