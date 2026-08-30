const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const assert = require("assert/strict");

async function expectRejects(fn, expectedCode) {
  try {
    await fn();
  } catch (error) {
    if (error.code === expectedCode) return;
    throw error;
  }
  throw new Error(`Expected error code ${expectedCode}`);
}

async function main() {
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-reference-library-"));

  const { ensureDatabase, readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const referenceAssetService = require("../services/referenceAssetService");
  const taskService = require("../services/taskService");
  const assetService = require("../services/assetService");
  const { uploadsDir } = require("../config/storagePaths");
  const actor = { id: "user-a", role: "designer" };

  await ensureDatabase();
  await fs.mkdir(uploadsDir, { recursive: true });

  const firstFile = "reference-a.png";
  const firstPath = path.join(uploadsDir, firstFile);
  await fs.writeFile(firstPath, "reference-a");
  const first = await referenceAssetService.createReferenceAsset({
    fileName: "reference-a.png",
    mimeType: "image/png",
    size: 11,
    url: `/uploads/${firstFile}`,
    thumbnailUrl: `/uploads/${firstFile}`,
    createdBy: "user-a"
  }, { actor });

  const second = await referenceAssetService.createReferenceAsset({
    fileName: "reference-b.png",
    mimeType: "image/png",
    size: 12,
    url: "https://example.test/reference-b.png",
    thumbnailUrl: "https://example.test/reference-b.png",
    createdBy: "user-b"
  }, { actor });

  const listed = await referenceAssetService.listReferenceAssets({}, actor);
  if (listed.length !== 2 || listed[0].id !== second.id) {
    throw new Error("Expected reference assets to be listed newest first");
  }
  const unavailable = await referenceAssetService.createReferenceAsset({
    fileName: "missing-object.png",
    mimeType: "image/png",
    size: 12,
    url: "/api/stored-objects/reference-assets/missing-object",
    thumbnailUrl: "/api/stored-objects/reference-assets/missing-object",
    storageType: "local",
    bucket: "local",
    objectKey: "frame/reference-assets/missing-object/source.png"
  }, { actor });
  assert.equal(
    (await referenceAssetService.listReferenceAssets({}, actor)).some((asset) => asset.id === unavailable.id),
    false,
    "reference assets whose local object is missing must not remain selectable"
  );
  assert.equal((await referenceAssetService.getReferenceAsset(first.id, actor)).id, first.id, "authorized lookup resolves a reference directly by id");
  await expectRejects(
    () => referenceAssetService.getReferenceAsset(first.id, { id: "user-b", role: "designer" }),
    "NOT_FOUND"
  );

  await referenceAssetService.deleteReferenceAsset(second.id, actor);
  if ((await referenceAssetService.listReferenceAssets({}, actor)).length !== 1) {
    throw new Error("Expected deleted library record to disappear");
  }

  const task = await taskService.createTask({
    title: "Reference reuse task",
    productName: "Demo product",
    workflowType: "single",
    createdBy: "user-a"
  }, actor);
  await expectRejects(() => assetService.createAssetsFromReferenceLibrary(task.id, {
    referenceAssetIds: [unavailable.id],
    type: "reference_layout",
    selectionMode: "single"
  }, actor), "IMAGE_ASSET_UNAVAILABLE");
  const third = await referenceAssetService.createReferenceAsset({
    fileName: "reference-c.png",
    mimeType: "image/png",
    size: 13,
    url: "https://example.test/reference-c.png",
    thumbnailUrl: "https://example.test/reference-c.png",
    createdBy: "user-a"
  }, { actor });
  const reused = await assetService.createAssetsFromReferenceLibrary(task.id, {
    referenceAssetIds: [first.id, third.id, first.id],
    type: "product_white_bg",
    selectionMode: "multiple"
  }, actor);
  assert.deepEqual(reused.map((asset) => asset.url), [first.url, third.url]);
  assert.ok(reused.every((asset) => asset.metadata.referenceAssetId));
  await expectRejects(() => assetService.createAssetsFromReferenceLibrary(task.id, {
    referenceAssetIds: [first.id, third.id],
    type: "product_white_bg",
    selectionMode: "single"
  }, actor), "VALIDATION_ERROR");
  const countBeforeInvalidBatch = (await readDatabase()).assets.length;
  await expectRejects(() => assetService.createAssetsFromReferenceLibrary(task.id, {
    referenceAssetIds: [first.id, "missing-reference"],
    type: "reference_layout",
    selectionMode: "multiple"
  }, actor), "NOT_FOUND");
  assert.equal((await readDatabase()).assets.length, countBeforeInvalidBatch, "invalid batches must not create partial task assets");
  await assetService.createAsset(task.id, {
    type: "reference_layout",
    fileName: first.fileName,
    mimeType: first.mimeType,
    size: first.size,
    url: first.url,
    thumbnailUrl: first.thumbnailUrl,
    storageType: first.storageType,
    createdBy: "user-a"
  }, { actor });

  await referenceAssetService.deleteReferenceAsset(first.id, actor);
  await fs.access(firstPath);
  const db = await readDatabase();
  if (db.referenceAssets.some((asset) => asset.id === first.id) || !db.assets.some((asset) => asset.url === first.url)) {
    throw new Error("Expected reuse deletion to keep the task asset and remove only the library record");
  }

  await expectRejects(
    () => referenceAssetService.deleteReferenceAsset("missing-reference", actor),
    "NOT_FOUND"
  );

  const retained = await referenceAssetService.createReferenceAsset({
    fileName: "reference-retained.png", mimeType: "image/png", size: 1,
    url: "https://example.test/reference-retained.png", createdBy: "user-a"
  }, { actor });
  await updateDatabase((current) => ({
    ...current,
    visualAnnotationSamples: [{ id: "annotation_sample_retained", referenceAssetId: retained.id }]
  }));
  await expectRejects(
    () => referenceAssetService.deleteReferenceAsset(retained.id, actor),
    "REFERENCE_ASSET_VISUAL_ANNOTATION_RETAINED"
  );

  console.log(JSON.stringify({ ok: true, storageDir: process.env.STORAGE_DIR, cases: 13 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
