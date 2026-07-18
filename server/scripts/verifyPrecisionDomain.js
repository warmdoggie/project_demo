const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-domain-"));

  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const precisionWorkflowService = require("../services/precisionWorkflowService");
  const storageRepository = require("../repositories/storageRepository");

  const task = await taskService.createTask({
    title: "LIP-024 精确详情图",
    workflowType: "precision",
    productName: "雾感丝绒唇釉",
    sku: "LIP-024",
    imageTypes: ["detail"],
    brief: {
      sellingPoints: "持久不脱妆",
      targetAudience: "欧美 20-35 岁女性",
      visualStyle: "高级商业摄影",
      layoutRequirement: "exact",
      productAngle: "正面略俯拍 15 度",
      copyPlacement: "标题左上，产品右侧",
      modelProfile: "25-30 岁成年女性",
      outputSize: "1500x1500"
    }
  });

  assert.equal(task.brief.layoutRequirement, "exact");
  assert.equal(task.brief.productAngle, "正面略俯拍 15 度");
  assert.equal(task.brief.copyPlacement, "标题左上，产品右侧");
  assert.equal(task.brief.modelProfile, "25-30 岁成年女性");
  assert.equal(task.brief.outputSize, "1500x1500");

  await assert.rejects(
    precisionWorkflowService.createPrecisionItem(task.id, { title: "缺失目标" }, "designer-1"),
    (error) => error.code === "VALIDATION_ERROR"
  );

  const item = await precisionWorkflowService.createPrecisionItem(task.id, {
    title: "D-01 核心卖点图",
    imageType: "detail",
    outputSize: "1500x1500",
    productionGoal: "严格按参考版式突出持久卖点",
    operationType: "manual",
    estimatedMinutes: 180
  }, "designer-1");

  assert.equal(item.status, "awaiting_assets");
  assert.equal(item.estimatedMinutes, 180);

  const updated = await precisionWorkflowService.updatePrecisionItem(item.id, {
    assignedTo: "designer-2",
    status: "ready"
  }, "operator-1");
  assert.equal(updated.assignedTo, "designer-2");
  assert.equal(updated.status, "ready");

  await assert.rejects(
    assetService.createAsset(task.id, {
      type: "unknown_precision_role",
      fileName: "unknown.png",
      url: "/uploads/unknown.png"
    }),
    (error) => error.code === "VALIDATION_ERROR"
  );

  const sourceAsset = await assetService.createAsset(task.id, {
    type: "source_image",
    fileName: "external-v1.png",
    url: "/uploads/external-v1.png",
    metadata: { precisionItemId: item.id, role: "source_image" }
  });
  assert.equal(sourceAsset.metadata.precisionItemId, item.id);

  const sourceVersion = await precisionWorkflowService.registerSourceVersion(item.id, {
    assetId: sourceAsset.id,
    title: "外部原图 V1"
  }, "designer-1");
  assert.equal(sourceVersion.versionNumber, 1);
  assert.equal(sourceVersion.sourceType, "external");

  const deliveryAsset = await assetService.createAsset(task.id, {
    type: "manual_delivery",
    fileName: "manual-v2.png",
    url: "/uploads/manual-v2.png",
    metadata: { precisionItemId: item.id, role: "manual_delivery" }
  });
  const manualVersion = await precisionWorkflowService.registerManualVersion(item.id, {
    assetId: deliveryAsset.id,
    parentVersionId: sourceVersion.id,
    title: "人工成品 V2"
  }, "designer-1");
  assert.equal(manualVersion.parentVersionId, sourceVersion.id);
  assert.equal(manualVersion.versionNumber, 2);
  assert.equal(manualVersion.sourceType, "manual");
  assert.equal(manualVersion.verificationStatus, "manual_review_required");

  const workspace = await precisionWorkflowService.getPrecisionWorkspace(task.id);
  assert.equal(workspace.task.id, task.id);
  assert.equal(workspace.items[0].id, item.id);
  assert.equal(workspace.assets.length, 2);
  assert.equal(workspace.versions.length, 2);

  const database = await storageRepository.readDatabase();
  assert.ok(Array.isArray(database.precisionItems));
  assert.ok(Array.isArray(database.precisionOperations));
  assert.ok(Array.isArray(database.performanceFeedback));
  assert.ok(database.auditLogs.some((entry) => entry.action === "precision_item.created"));
  assert.ok(database.auditLogs.some((entry) => entry.action === "precision_item.updated"));

  console.log(JSON.stringify({ ok: true, cases: 32, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
