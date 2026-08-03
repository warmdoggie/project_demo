const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sku-image-service-"));
  process.env.STORAGE_DRIVER = "json";
  process.env.AI_PROVIDER = "mock";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const generationRunner = require("../services/generationRunner");
  const generationService = require("../services/generationService");
  const historyService = require("../services/historyService");
  const skuImageService = require("../services/skuImageService");

  const task = await taskService.createTask({ title: "04 Watermelon", sku: "04", workflowType: "sku_image", imageTypes: ["sku", "model"] });
  const asset = await assetService.createAsset(task.id, { type: "product_white_bg", fileName: "04.png", mimeType: "image/png", url: "/uploads/04.png" });
  const facts = { productType: "唇釉", skuName: "04 Watermelon", colorDescription: "西瓜红", colorValue: "#D7193F", textureType: "水润镜面", notes: "半透明", confirmed: true };
  const originalTask = await taskService.getTaskById(task.id);
  await assert.rejects(() => skuImageService.generateSkuImages(task.id, {
    facts: { ...facts, skuName: "Rejected SKU", confirmed: false }, assetIds: [asset.id]
  }, "designer_1"), /confirm color and texture/i);
  const rejectedTask = await taskService.getTaskById(task.id);
  assert.deepEqual(
    { title: rejectedTask.title, sku: rejectedTask.sku, brief: rejectedTask.brief },
    { title: originalTask.title, sku: originalTask.sku, brief: originalTask.brief }
  );
  await assert.rejects(() => skuImageService.generateSkuImages(task.id, {
    facts: { ...facts, skuName: "Missing Facts SKU", textureType: "" }, assetIds: [asset.id]
  }, "designer_1"), /facts are incomplete/i);
  const missingFactsTask = await taskService.getTaskById(task.id);
  assert.deepEqual(
    { title: missingFactsTask.title, sku: missingFactsTask.sku, brief: missingFactsTask.brief },
    { title: originalTask.title, sku: originalTask.sku, brief: originalTask.brief }
  );
  const started = await skuImageService.generateSkuImages(task.id, {
    facts, assetIds: [asset.id], kinds: ["texture", "model"], modelConfig: { provider: "mock" }, idempotencyKey: "sku-service-test"
  }, "designer_1");
  assert.deepEqual(started.jobs.map((item) => item.kind), ["texture", "model"]);
  assert.ok(started.jobs.every((item) => item.job.requestedCount === 2));
  started.jobs.forEach(({ job }) => generationRunner.enqueueGenerationJob(job.id));

  const details = [];
  for (const { job } of started.jobs) {
    let detail;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      detail = await generationService.getGenerationJob(job.id);
      if (["succeeded", "partial_failed", "failed"].includes(detail.job.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(detail.versions.length, 2);
    assert.ok(detail.versions.every((version) => version.isSaved === false));
    details.push(detail);
  }
  assert.equal((await historyService.listHistory({ workflowType: "sku_image" })).length, 0);
  const selected = await skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[1].versions[0].id]);
  assert.equal(selected.versions.length, 2);
  assert.deepEqual((await historyService.listHistory({ workflowType: "sku_image" })).map((item) => item.imageType).sort(), ["model", "sku"]);
  await assert.rejects(() => skuImageService.selectSkuImageResults(task.id, [details[0].versions[0].id, details[0].versions[1].id]), /one texture/i);
  console.log(JSON.stringify({ ok: true, cases: 13 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
