const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  delete process.env.AI_PROVIDER;
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-provider-"));
  const uploadsDir = path.join(process.env.STORAGE_DIR, "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });
  await Promise.all([
    "model-apple.png",
    "target-apple.png"
  ].map((fileName) => fs.writeFile(path.join(uploadsDir, fileName), "fixture")));
  const {
    assertPrecisionCapabilities,
    getPrecisionCapabilities
  } = require("../providers/precisionProviderCapabilities");
  const { buildApimartGuidedEditFields } = require("../providers/apimartPrecisionContract");
  const generationProvider = require("../providers/generationProvider");
  const apimartProvider = require("../providers/apimartProvider");
  const testImageGenerationFixture = require("./testImageGenerationFixture");
  const { assertLivePrecisionReady } = require("./smokePrecisionProviderLive");

  assert.deepEqual(
    buildApimartGuidedEditFields({}, { referenceImageUrls: ["source"] }),
    { size: "1:1", resolution: "1K" }
  );
  assert.deepEqual(
    buildApimartGuidedEditFields({}, { referenceImageUrls: ["source", "reference"] }),
    { size: "1:1", resolution: "1K" }
  );
  assert.deepEqual(
    buildApimartGuidedEditFields(
      { modelConfig: { size: "4:5", resolution: "2K" } },
      { referenceImageUrls: ["canonical", "detail"] }
    ),
    { size: "4:5", resolution: "1K" },
    "Legacy guided-edit must ignore caller resolution and retain the frozen 1K default"
  );
  assert.throws(
    () => buildApimartGuidedEditFields({}, { referenceImageUrls: [] }),
    (error) => error.code === "VALIDATION_ERROR"
  );

  process.env.AI_PROVIDER = "apimart";
  assert.equal(generationProvider.resolveProviderName({
    operationMode: "guided_edit",
    modelConfig: { provider: "apimart" }
  }), "apimart");
  assert.equal(generationProvider.resolveProviderName({
    operationMode: "exact_edit",
    modelConfig: { provider: "apimart" }
  }), "apimart");
  assert.equal(generationProvider.resolveProviderName({
    operationMode: "generate",
    modelConfig: { provider: "apimart" }
  }), "apimart", "Persisted provider selection must override a conflicting runtime default");
  delete process.env.AI_PROVIDER;

  assert.throws(
    () => assertLivePrecisionReady({
      AI_PROVIDER: "apimart",
      APIMART_EXACT_EDIT_ENABLED: "true",
      APIMART_IMAGE_MODEL: "wan2.7-image"
    }),
    /PRECISION_LIVE_CONFIRMED=true/
  );
  assert.doesNotThrow(() => assertLivePrecisionReady({
    AI_PROVIDER: "apimart",
    APIMART_EXACT_EDIT_ENABLED: "true",
    APIMART_IMAGE_MODEL: "wan2.7-image",
    APIMART_API_KEY: "configured",
    APIMART_BASE_URL: "https://example.test/v1",
    PRECISION_SOURCE_IMAGE_PATH: "source.png",
    PRECISION_REPLACEMENT_IMAGE_PATH: "replacement.png",
    PRECISION_LIVE_CONFIRMED: "true"
  }));
  assert.doesNotThrow(() => assertLivePrecisionReady({
    AI_PROVIDER: "apimart",
    APIMART_IMAGE_MODEL: "gemini-3.1-flash-image-preview",
    APIMART_API_KEY: "configured",
    APIMART_BASE_URL: "https://example.test/v1",
    PRECISION_EDIT_MODE: "guided_edit",
    PRECISION_SOURCE_IMAGE_PATH: "source.png",
    PRECISION_REPLACEMENT_IMAGE_PATH: "replacement.png",
    PRECISION_LIVE_CONFIRMED: "true"
  }));

  assert.equal(getPrecisionCapabilities("mock").exactEdit, true);
  assert.equal(getPrecisionCapabilities("mock").multipleReferences, true);
  assert.throws(
    () => assertPrecisionCapabilities("gemini", {
      exactEdit: true,
      multipleReferences: true,
      roleAwareInputs: true,
      editRegion: true
    }),
    (error) => error.status === 409
      && error.code === "PROVIDER_CAPABILITY_UNSUPPORTED"
      && error.details.missingCapabilities.includes("exactEdit")
  );

  delete process.env.APIMART_EXACT_EDIT_ENABLED;
  assert.equal(getPrecisionCapabilities("apimart").exactEdit, false);
  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_IMAGE_MODEL = "unsupported-gemini-fixture";
  assert.deepEqual(getPrecisionCapabilities("apimart"), {
    exactEdit: false,
    multipleReferences: false,
    roleAwareInputs: false,
    editRegion: false
  });
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  assert.deepEqual(getPrecisionCapabilities("apimart"), {
    exactEdit: true,
    multipleReferences: true,
    roleAwareInputs: true,
    editRegion: true
  });
  assert.equal(
    getPrecisionCapabilities("apimart", { modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" } }).exactEdit,
    false,
    "Gemini must remain outside the strict exact-edit allowlist until live verification exists"
  );

  await assert.rejects(
    generationProvider.generate({
      operationMode: "exact_edit",
      modelConfig: { provider: "gemini" },
      assetRoles: { sourceImageId: "asset-source", replacementReferenceIds: ["asset-apple"] },
      editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 }
    }),
    (error) => error.code === "PROVIDER_CAPABILITY_UNSUPPORTED"
  );

  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  apimartProvider.generate = testImageGenerationFixture.generate;
  const mock = await generationProvider.generate({
    operationMode: "exact_edit",
    modelConfig: { provider: "apimart", model: "wan2.7-image", size: "1:1" },
    requestedCount: 1,
    slotIndex: 1,
    prompt: { userPrompt: "只替换苹果" },
    assetRoles: { sourceImageId: "asset-source", replacementReferenceIds: ["asset-apple"] },
    editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 }
  });
  assert.equal(mock.outputs[0].metadata.operationMode, "exact_edit");
  assert.equal(mock.outputs[0].metadata.sourceAssetId, "asset-source");
  assert.deepEqual(mock.outputs[0].metadata.replacementReferenceIds, ["asset-apple"]);
  assert.deepEqual(mock.outputs[0].metadata.precisionFidelityChecks.map((check) => check.key), [
    "source_preservation", "product_facts", "replacement_match", "local_blend"
  ]);

  delete process.env.APIMART_EXACT_EDIT_ENABLED;
  delete process.env.APIMART_IMAGE_MODEL;
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const precisionWorkflowService = require("../services/precisionWorkflowService");
  const actor = { id: "designer-1", role: "designer" };
  const task = await taskService.createTask({
    title: "苹果精确替换",
    workflowType: "precision",
    imageTypes: ["main"],
    brief: { layoutRequirement: "exact", outputSize: "1500x1500" }
  }, actor);
  const item = await precisionWorkflowService.createPrecisionItem(task.id, {
    title: "模特主图",
    imageType: "main",
    outputSize: "1500x1500",
    productionGoal: "只替换模特手中的苹果",
    operationType: "object_replacement"
  }, actor);
  const source = await assetService.createAsset(task.id, {
    type: "source_image",
    fileName: "model-apple.png",
    url: "/uploads/model-apple.png",
    metadata: { precisionItemId: item.id }
  }, { actor });
  const apple = await assetService.createAsset(task.id, {
    type: "replacement_reference",
    fileName: "target-apple.png",
    url: "/uploads/target-apple.png",
    metadata: { precisionItemId: item.id }
  }, { actor });

  const guided = await precisionWorkflowService.createExactEditOperation(item.id, {
    editMode: "guided_edit",
    sourceImageId: source.id,
    replacementReferenceIds: [apple.id],
    instruction: "Use the replacement as semantic guidance",
    editRegion: { x: 0.58, y: 0.38, width: 0.24, height: 0.31 },
    lockedElements: ["background", "layout"],
    allowedChanges: ["selected object"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", quality: "high" }
  }, actor);
  assert.equal(guided.job.operationMode, "guided_edit");
  assert.equal(guided.job.modelConfig.provider, "apimart");
  assert.equal(guided.job.modelConfig.size, "1:1");
  assert.equal(guided.job.modelConfig.quality, "high");

  await assert.rejects(
    precisionWorkflowService.createExactEditOperation(item.id, {
      sourceImageId: source.id,
      instruction: "只修改苹果",
      editRegion: { x: 1.1, y: 0.3, width: 0.2, height: 0.2 },
      lockedElements: ["模特"],
      allowedChanges: ["苹果"],
      modelConfig: { provider: "mock" }
    }, actor),
    (error) => error.code === "VALIDATION_ERROR"
  );

  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  const exact = await precisionWorkflowService.createExactEditOperation(item.id, {
    sourceImageId: source.id,
    replacementReferenceIds: [apple.id],
    instruction: "只把模特右手中的苹果替换为参考苹果",
    editRegion: { x: 0.58, y: 0.38, width: 0.24, height: 0.31 },
    lockedElements: ["模特身份", "脸部", "手势", "服装", "背景", "构图"],
    allowedChanges: ["右手中的苹果", "苹果边缘", "苹果环境光影"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1" }
  }, actor);
  assert.deepEqual(exact.job.inputAssetIds, [source.id, apple.id]);
  assert.equal(exact.job.operationMode, "exact_edit");
  assert.equal(exact.job.assetRoles.sourceImageId, source.id);
  assert.equal(exact.job.precisionOperationId, exact.operation.id);
  assert.deepEqual(exact.job.lockedElements, ["模特身份", "脸部", "手势", "服装", "背景", "构图"]);

  delete process.env.APIMART_EXACT_EDIT_ENABLED;
  delete process.env.APIMART_IMAGE_MODEL;
  console.log(JSON.stringify({ ok: true, cases: 24, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
