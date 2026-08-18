const assert = require("assert/strict");
const keys = require("../storage/objectKeys");
const urls = require("../storage/storedObjectUrls");

assert.equal(
  keys.referenceSourceKey({ assetId: "reference_1", extension: "png" }),
  "frame/reference-assets/reference_1/source.png"
);
assert.equal(
  keys.referenceVersionKey({ assetId: "reference_1", versionId: "version_2", extension: "jpg" }),
  "frame/reference-assets/reference_1/versions/version_2.jpg"
);
assert.equal(
  keys.taskSourceKey({ taskId: "task_1", assetId: "asset_1", extension: "jpg" }),
  "frame/tasks/task_1/sources/asset_1.jpg"
);
assert.equal(
  keys.generationVersionKey({ taskId: "task_1", generationJobId: "job_1", slotId: "hero", versionId: "version_2", extension: "webp" }),
  "frame/tasks/task_1/generations/job_1/hero/version_2.webp"
);
assert.equal(
  keys.productImageSourceKey({ productImageId: "product_image_1", extension: "png" }),
  "frame/product-images/product_image_1/source.png"
);
assert.equal(urls.storedProductImageUrl("product_image_1"), "/api/stored-objects/product-images/product_image_1");
assert.equal(keys.backupKey(new Date("2026-07-28T02:03:04Z")), "frame/backups/postgres/2026/07/2026-07-28-020304.sql.gz");
assert.equal(keys.temporaryKey({ executionId: "run_1", fileName: "upload.gif" }), "frame/temporary/run_1/upload.gif");
assert.equal(keys.extensionForMimeType("image/jpeg"), "jpg");
assert.equal(keys.extensionForMimeType("image/png"), "png");
assert.equal(keys.extensionForMimeType("image/webp"), "webp");
assert.equal(keys.extensionForMimeType("image/gif"), "gif");
assert.throws(() => keys.extensionForMimeType("image/svg+xml"), /UNSUPPORTED_IMAGE_TYPE/);
assert.throws(() => keys.taskSourceKey({ taskId: "task_1", assetId: "asset_1", extension: "svg" }), /UNSUPPORTED_IMAGE_TYPE/);
assert.throws(() => keys.taskSourceKey({ taskId: "../escape", assetId: "asset_1", extension: "png" }), /safe path segment/);
assert.throws(() => keys.temporaryKey({ executionId: "run_1", fileName: "../secret" }), /safe file name/);
assert.throws(() => keys.taskSourceKey({ taskId: "task\\one", assetId: "asset_1", extension: "png" }), /safe path segment/);
assert.throws(() => keys.productImageSourceKey({ productImageId: "../escape", extension: "png" }), /safe path segment/);

console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
