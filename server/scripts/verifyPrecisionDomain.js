const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  delete process.env.AI_PROVIDER;
  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-domain-"));
  const uploadsDir = path.join(process.env.STORAGE_DIR, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await Promise.all([
    "external-v1.png",
    "manual-v2.png",
    "apple.png"
  ].map((fileName) => fs.writeFile(path.join(uploadsDir, fileName), "fixture")));

  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const precisionWorkflowService = require("../services/precisionWorkflowService");
  const precisionFidelityService = require("../services/precisionFidelityService");
  const generationService = require("../services/generationService");
  const versionService = require("../services/versionService");
  const storageRepository = require("../repositories/storageRepository");
  const actor = { id: "designer-1", role: "designer" };
  const wrapActor = (service, methods) => Object.entries(methods).forEach(([method, arity]) => {
    const original = service[method];
    service[method] = (...input) => original(...input.slice(0, arity), actor);
  });
  wrapActor(taskService, { createTask: 1 });
  wrapActor(precisionWorkflowService, { createPrecisionItem: 2, updatePrecisionItem: 2, getPrecisionWorkspace: 1, registerSourceVersion: 2, registerManualVersion: 2, createExactEditOperation: 2 });
  wrapActor(versionService, { createReview: 2, selectVersion: 1 });
  wrapActor(precisionFidelityService, { getPrecisionVerificationReport: 1 });
  const createAsset = assetService.createAsset;
  assetService.createAsset = (taskId, input, options = {}) => createAsset(taskId, input, { ...options, actor });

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
  assert.equal(sourceVersion.isSaved, false);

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
  await assert.rejects(
    versionService.selectVersion(manualVersion.id),
    (error) => error.code === "FIDELITY_NOT_PASSED"
  );
  const approvedManual = await versionService.createReview(manualVersion.id, {
    decision: "approve",
    reviewerId: "reviewer-manual",
    note: "人工完成稿已逐项检查"
  });
  assert.equal(approvedManual.review.decision, "approve");
  assert.equal(approvedManual.version.isSelected, true);

  const replacementAsset = await assetService.createAsset(task.id, {
    type: "replacement_reference",
    fileName: "apple.png",
    url: "/uploads/apple.png",
    metadata: { precisionItemId: item.id }
  });
  const exact = await precisionWorkflowService.createExactEditOperation(item.id, {
    sourceImageId: sourceAsset.id,
    replacementReferenceIds: [replacementAsset.id],
    instruction: "只替换苹果",
    editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 },
    lockedElements: ["人物", "手势", "背景"],
    allowedChanges: ["苹果", "苹果边缘光影"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
  }, "designer-1");
  await generationService.markSlotRunning(exact.job.id, exact.job.slots[0].id);
  await generationService.markSlotSaving(exact.job.id, exact.job.slots[0].id);
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  const completed = await generationService.completeSlot(exact.job.id, exact.job.slots[0].id, {
    body: Buffer.from("exact-edit-image"),
    fileName: "exact-v2.png",
    mimeType: "image/png",
    metadata: {
      provider: "apimart",
      model: "wan2.7-image",
      modelFamily: "wan2.7",
      editMode: "exact_edit",
      upstreamTaskId: "task_precision_fixture",
      providerLatencyMs: 42,
      authorization: "Bearer must-not-persist",
      precisionFidelityChecks: [
        { key: "source_preservation", state: "match", score: 0.99, reason: "Locked regions match" },
        { key: "product_facts", state: "match", score: 0.98, reason: "Product facts match" },
        { key: "replacement_match", state: "match", score: 0.96, reason: "Apple matches reference" },
        { key: "local_blend", state: "match", score: 0.94, reason: "Edges and lighting are natural" }
      ]
    }
  });
  assert.equal(completed.version.verificationStatus, "passed");
  assert.deepEqual(completed.version.providerDiagnostics, {
    provider: "apimart",
    model: "wan2.7-image",
    modelFamily: "wan2.7",
    editMode: "exact_edit",
    upstreamTaskId: "task_precision_fixture",
    providerLatencyMs: 42,
    storageType: "local"
  });
  assert.equal(completed.version.providerDiagnostics.authorization, undefined);
  const verificationReport = await precisionFidelityService.getPrecisionVerificationReport(completed.version.id);
  assert.deepEqual(verificationReport.checks.map((check) => check.key), [
    "source_preservation", "product_facts", "replacement_match", "local_blend"
  ]);

  const pausedExact = await precisionWorkflowService.createExactEditOperation(item.id, {
    sourceImageId: sourceAsset.id,
    replacementReferenceIds: [replacementAsset.id],
    instruction: "暂停保真时只替换苹果",
    editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 },
    lockedElements: ["人物", "手势", "背景"],
    allowedChanges: ["苹果", "苹果边缘光影"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
  }, "designer-1");
  await generationService.markSlotRunning(pausedExact.job.id, pausedExact.job.slots[0].id);
  await generationService.markSlotSaving(pausedExact.job.id, pausedExact.job.slots[0].id);
  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  const reportsBeforePausedExact = (await storageRepository.readDatabase()).verificationReports.length;
  const pausedCompleted = await generationService.completeSlot(pausedExact.job.id, pausedExact.job.slots[0].id, {
    body: Buffer.from("exact-paused-image"),
    fileName: "exact-paused.png",
    mimeType: "image/png",
    metadata: { provider: "apimart", model: "wan2.7-image", upstreamTaskId: "task_precision_paused" }
  });
  const reportsAfterPausedExact = (await storageRepository.readDatabase()).verificationReports.length;
  assert.equal(pausedCompleted.job.status, "succeeded");
  assert.equal(pausedCompleted.job.slots[0].status, "succeeded");
  assert.equal(pausedCompleted.version.verificationStatus, "not_required");
  assert.equal(reportsAfterPausedExact, reportsBeforePausedExact);
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  assert.equal((await versionService.selectVersion(completed.version.id)).version.isSelected, true);
  const approved = await versionService.createReview(completed.version.id, {
    decision: "approve",
    reviewerId: "reviewer-1",
    note: "保真与排版通过"
  });
  assert.equal(approved.review.decision, "approve");
  assert.equal((await precisionWorkflowService.getPrecisionWorkspace(task.id)).items[0].status, "adopted");

  const workspace = await precisionWorkflowService.getPrecisionWorkspace(task.id);
  assert.equal(workspace.task.id, task.id);
  assert.equal(workspace.items[0].id, item.id);
  assert.equal(workspace.assets.length, 5);
  assert.equal(workspace.versions.length, 4);

  const database = await storageRepository.readDatabase();
  assert.ok(Array.isArray(database.precisionItems));
  assert.ok(Array.isArray(database.precisionOperations));
  assert.ok(Array.isArray(database.performanceFeedback));
  assert.ok(database.auditLogs.some((entry) => entry.action === "precision_item.created"));
  assert.ok(database.auditLogs.some((entry) => entry.action === "precision_item.updated"));

  console.log(JSON.stringify({ ok: true, cases: 47, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
