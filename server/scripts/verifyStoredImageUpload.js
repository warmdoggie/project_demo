const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const testStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), "frame-stored-upload-"));
process.env.STORAGE_DRIVER = "sqlite";
process.env.STORAGE_DIR = testStorageDir;
process.env.OBJECT_STORAGE_DRIVER = "local";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const TWO_FRAME_GIF = Buffer.from(
  "R0lGODlhAgACAIAAAExpcf8AACH5BAUAAAAALAAAAAACAAIAAAICjFMAIfkEBQAAAAAsAAAAAAIAAgCATGlxAAD/AgKMUwA7",
  "base64"
);

function pngWithDimensions(width, height) {
  const buffer = Buffer.from(ONE_PIXEL_PNG);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);

  let crc = 0xffffffff;
  for (const byte of buffer.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  buffer.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 29);
  return buffer;
}

function imageFile(overrides = {}) {
  const buffer = overrides.buffer || ONE_PIXEL_PNG;
  return {
    originalname: "pixel.png",
    mimetype: "image/png",
    size: buffer.length,
    buffer,
    ...overrides
  };
}

async function expectValidationError(action, label) {
  await assert.rejects(action, (error) => {
    assert.equal(error.code, "VALIDATION_ERROR", label);
    return true;
  });
}

async function validationCases() {
  const { validateImageFile } = require("../middleware/validateImageUpload");
  assert.deepEqual(await validateImageFile(imageFile()), {
    extension: "png",
    mimeType: "image/png",
    width: 1,
    height: 1,
    sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460"
  });
  assert.deepEqual(await validateImageFile(imageFile({
    originalname: "pixel.jpg",
    mimetype: "image/png"
  })), {
    extension: "png",
    mimeType: "image/png",
    width: 1,
    height: 1,
    sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460"
  });
  assert.deepEqual(await validateImageFile(imageFile({
    originalname: "pixel.jpg",
    mimetype: "image/jpeg"
  })), {
    extension: "png",
    mimeType: "image/png",
    width: 1,
    height: 1,
    sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460"
  });

  await expectValidationError(
    () => validateImageFile(imageFile({ originalname: "text.txt" })),
    "a png declaration must not make a .txt upload valid"
  );
  await expectValidationError(
    () => validateImageFile(imageFile({ buffer: Buffer.from("%PDF-1.7\n1 0 obj\n"), size: 17 })),
    "an image MIME declaration must not make unknown bytes valid"
  );
  const oversized = Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(30 * 1024 * 1024)]);
  await expectValidationError(
    () => validateImageFile(imageFile({ buffer: oversized, size: oversized.length })),
    "uploads larger than 30 MiB must be rejected"
  );
  const acceptedAtNewLimit = Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(20 * 1024 * 1024)]);
  assert.equal(
    (await validateImageFile(imageFile({ buffer: acceptedAtNewLimit, size: acceptedAtNewLimit.length }))).extension,
    "png",
    "uploads within the 30 MiB limit must be accepted"
  );
  const tooManyPixels = pngWithDimensions(10000, 5000);
  await expectValidationError(
    () => validateImageFile(imageFile({ buffer: tooManyPixels, size: tooManyPixels.length })),
    "images larger than 40,000,000 pixels must be rejected"
  );
  await expectValidationError(
    () => validateImageFile(imageFile({
      originalname: "animated.gif",
      mimetype: "image/gif",
      buffer: TWO_FRAME_GIF,
      size: TWO_FRAME_GIF.length
    }), { maxPixels: 7 }),
    "the pixel limit must include every frame of an animated image"
  );
}

function createFakes(options = {}) {
  const calls = { puts: [], deletes: [], errors: [] };
  const objectStorage = {
    async putObject(input) {
      calls.puts.push(input);
      return { key: input.key, etag: "etag", size: input.body.length };
    },
    async deleteObject(input) {
      calls.deletes.push(input);
      if (options.deleteError) throw options.deleteError;
    }
  };
  const logger = {
    error(...args) {
      calls.errors.push(args);
    }
  };
  return { calls, objectStorage, logger };
}

async function persistenceCases() {
  const { createStoredImageService } = require("../services/storedImageService");
  const actor = { id: "user_1", role: "designer" };
  const taskFakes = createFakes();
  const taskService = createStoredImageService({
    objectStorage: taskFakes.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "asset_1",
    readDatabase: async () => ({ tasks: [{ id: "task_1", ownerUserId: actor.id }] }),
    createAsset: async (taskId, input, options) => {
      assert.equal(options.allowPreallocatedId, true);
      assert.deepEqual(options.actor, actor);
      return { taskId, ...input };
    },
    logger: taskFakes.logger
  });
  const created = await taskService.persistTaskUpload({
    taskId: "task_1",
    type: "reference_layout",
    file: imageFile(),
    actor,
    metadata: { source: "browser" },
    sortOrder: 2
  });
  assert.deepEqual({
    id: created.id,
    taskId: created.taskId,
    storageType: created.storageType,
    bucket: created.bucket,
    objectKey: created.objectKey,
    url: created.url,
    thumbnailUrl: created.thumbnailUrl,
    mimeType: created.mimeType,
    width: created.width,
    height: created.height
  }, {
    id: "asset_1",
    taskId: "task_1",
    storageType: "oss",
    bucket: "heci-002",
    objectKey: "frame/tasks/task_1/sources/asset_1.png",
    url: "/api/stored-objects/assets/asset_1",
    thumbnailUrl: "/api/stored-objects/assets/asset_1",
    mimeType: "image/png",
    width: 1,
    height: 1
  });
  assert.equal(taskFakes.calls.puts.length, 1);
  assert.equal(taskFakes.calls.puts[0].key, "frame/tasks/task_1/sources/asset_1.png");
  assert.equal(taskFakes.calls.puts[0].ifAbsent, true, "immutable source keys must use create-only writes");
  assert.ok(taskFakes.calls.puts[0].body.equals(ONE_PIXEL_PNG));

  const referenceFakes = createFakes();
  const referenceService = createStoredImageService({
    objectStorage: referenceFakes.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "reference_1",
    createReferenceAsset: async (input, options) => {
      assert.equal(options.allowPreallocatedId, true);
      assert.deepEqual(options.actor, actor);
      return input;
    },
    logger: referenceFakes.logger
  });
  const reference = await referenceService.persistReferenceUpload({ file: imageFile(), actor });
  assert.equal(reference.objectKey, "frame/reference-assets/reference_1/source.png");
  assert.equal(reference.url, "/api/stored-objects/reference-assets/reference_1");
  assert.equal(reference.thumbnailUrl, reference.url);
  assert.equal(reference.width, 1);
  assert.equal(reference.height, 1);

  const productFakes = createFakes();
  const productService = createStoredImageService({
    objectStorage: productFakes.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "product_image_1",
    createProductImages: async (productCardId, input, actorId, options) => {
      assert.equal(productCardId, "card_1");
      assert.equal(actorId, actor.id);
      assert.deepEqual(options.preallocatedIds, ["product_image_1"]);
      return [{ id: options.preallocatedIds[0], ...input.images[0] }];
    },
    logger: productFakes.logger
  });
  const product = await productService.persistProductImageUpload({
    productCardId: "card_1",
    file: imageFile(),
    metadata: { role: "primary", productSkuId: "sku_1" },
    actorId: actor.id
  });
  assert.equal(product.objectKey, "frame/product-images/product_image_1/source.png");
  assert.equal(product.url, "/api/stored-objects/product-images/product_image_1");
  assert.equal(product.storageType, "oss");
  assert.equal(product.width, 1);
  assert.equal(product.height, 1);
  assert.equal(productFakes.calls.puts.length, 1);
}

async function immutableObjectCases() {
  const { createLocalObjectStorage } = require("../storage/localObjectStorage");
  const local = createLocalObjectStorage({ rootDir: path.join(testStorageDir, "immutable-objects") });
  const key = "frame/tasks/task_1/sources/collision.png";
  await local.putObject({ key, body: ONE_PIXEL_PNG, contentType: "image/png", ifAbsent: true });
  await assert.rejects(
    () => local.putObject({ key, body: Buffer.from("replacement"), contentType: "image/png", ifAbsent: true }),
    "a create-only local write must reject an existing immutable key"
  );
  assert.ok((await local.getObject({ key })).body.equals(ONE_PIXEL_PNG), "a collision must preserve the original bytes");

  let ossHeaders;
  const { createOssObjectStorage } = require("../storage/ossObjectStorage");
  const oss = createOssObjectStorage({
    dataClient: {
      async put(name, body, options) {
        void name;
        void body;
        ossHeaders = options.headers;
        return { res: { headers: {} } };
      }
    },
    signingClient: {}
  });
  await oss.putObject({ key, body: ONE_PIXEL_PNG, contentType: "image/png", ifAbsent: true });
  assert.equal(ossHeaders["x-oss-forbid-overwrite"], "true", "OSS create-only writes must forbid overwrite atomically");
}

async function rollbackCases() {
  const { createStoredImageService } = require("../services/storedImageService");
  const actor = { id: "user_1", role: "designer" };
  const readDatabase = async () => ({ tasks: [{ id: "task_1", ownerUserId: actor.id }] });
  const databaseError = new Error("database unavailable");
  const fakes = createFakes();
  const service = createStoredImageService({
    objectStorage: fakes.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "asset_rollback",
    readDatabase,
    createAsset: async () => { throw databaseError; },
    logger: fakes.logger
  });
  await assert.rejects(
    () => service.persistTaskUpload({ taskId: "task_1", type: "reference_layout", file: imageFile(), actor }),
    (error) => error === databaseError
  );
  assert.deepEqual(fakes.calls.deletes, [{ key: "frame/tasks/task_1/sources/asset_rollback.png" }]);

  const deleteError = new Error("delete unavailable");
  const failingRollback = createFakes({ deleteError });
  const serviceWithFailedRollback = createStoredImageService({
    objectStorage: failingRollback.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "asset_failed_rollback",
    readDatabase,
    createAsset: async () => { throw databaseError; },
    logger: failingRollback.logger
  });
  await assert.rejects(
    () => serviceWithFailedRollback.persistTaskUpload({ taskId: "task_1", type: "reference_layout", file: imageFile(), actor }),
    (error) => error === databaseError
  );
  assert.equal(failingRollback.calls.deletes.length, 1);

  const productRollback = createFakes();
  const productRollbackService = createStoredImageService({
    objectStorage: productRollback.objectStorage,
    bucket: "heci-002",
    storageType: "oss",
    createId: () => "product_image_rollback",
    createProductImages: async () => { throw databaseError; },
    logger: productRollback.logger
  });
  await assert.rejects(
    () => productRollbackService.persistProductImageUpload({
      productCardId: "card_1",
      file: imageFile(),
      metadata: { role: "primary" },
      actorId: actor.id
    }),
    (error) => error === databaseError
  );
  assert.deepEqual(productRollback.calls.deletes, [{ key: "frame/product-images/product_image_rollback/source.png" }]);
  assert.equal(failingRollback.calls.errors.length, 1, "a failed rollback must be diagnosable");
  assert.equal(failingRollback.calls.errors[0][1].error, deleteError);
  assert.equal(failingRollback.calls.errors[0][1].originalError, databaseError);
}

async function internalIdCases() {
  const { ensureDatabase } = require("../repositories/storageRepository");
  const { createTask } = require("../services/taskService");
  const { createAsset } = require("../services/assetService");
  const { createAssetsFromReferenceLibrary } = require("../services/assetService");
  const { createReferenceAsset } = require("../services/referenceAssetService");
  const actor = { id: "user_1", role: "designer" };
  await ensureDatabase();
  const task = await createTask({ title: "ID boundary", productName: "Demo", workflowType: "single" }, actor);
  const fields = {
    type: "reference_layout",
    fileName: "pixel.png",
    mimeType: "image/png",
    size: ONE_PIXEL_PNG.length,
    url: "/api/stored-objects/assets/internal_asset",
    storageType: "oss"
  };
  const internal = await createAsset(task.id, { ...fields, id: "internal_asset" }, { allowPreallocatedId: true, actor });
  assert.equal(internal.id, "internal_asset");
  const publicInput = await createAsset(task.id, { ...fields, id: internal.id }, { actor });
  assert.notEqual(publicInput.id, internal.id, "public input must not choose or overwrite an existing ID");
  const internalReference = await createReferenceAsset({
    ...fields,
    id: "internal_reference",
    url: "/api/stored-objects/reference-assets/internal_reference",
    bucket: "heci-002",
    objectKey: "frame/reference-assets/internal_reference/source.png",
    sha256: "a".repeat(64),
    width: 1,
    height: 1
  }, { allowPreallocatedId: true, actor });
  assert.equal(internalReference.id, "internal_reference");
  const publicReference = await createReferenceAsset({ ...fields, id: internalReference.id }, { actor });
  assert.notEqual(publicReference.id, internalReference.id, "public reference input must not choose an existing ID");
  const [reused] = await createAssetsFromReferenceLibrary(task.id, {
    referenceAssetIds: [internalReference.id],
    type: "product_white_bg",
    selectionMode: "single"
  }, actor);
  assert.deepEqual({
    bucket: reused.bucket,
    objectKey: reused.objectKey,
    sha256: reused.sha256,
    width: reused.width,
    height: reused.height,
    url: reused.url,
    thumbnailUrl: reused.thumbnailUrl
  }, {
    bucket: "heci-002",
    objectKey: "frame/reference-assets/internal_reference/source.png",
    sha256: "a".repeat(64),
    width: 1,
    height: 1,
    url: `/api/stored-objects/assets/${reused.id}`,
    thumbnailUrl: `/api/stored-objects/assets/${reused.id}`
  });
}

function multipartRequest(files, fields = {}) {
  const boundary = "frame-stored-upload-boundary";
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${file.name}"\r\nContent-Type: image/png\r\n\r\n`
    ));
    parts.push(file.buffer, Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function routeCases() {
  const express = require("express");
  const storedImageService = require("../services/storedImageService");
  const assetService = require("../services/assetService");
  const taskCalls = [];
  const referenceCalls = [];
  let active = 0;
  let maxActive = 0;
  let metadataCreates = 0;
  const originalTaskPersist = storedImageService.persistTaskUpload;
  const originalReferencePersist = storedImageService.persistReferenceUpload;
  const originalCreateAsset = assetService.createAsset;
  storedImageService.persistTaskUpload = async (input) => {
    assert.ok(Buffer.isBuffer(input.file.buffer));
    assert.equal(input.file.path, undefined);
    assert.equal(input.file.filename, undefined);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    taskCalls.push(input);
    return { id: `asset_${taskCalls.length}`, taskId: input.taskId };
  };
  storedImageService.persistReferenceUpload = async (input) => {
    assert.ok(Buffer.isBuffer(input.file.buffer));
    referenceCalls.push(input);
    return { id: `reference_${referenceCalls.length}` };
  };
  assetService.createAsset = async () => {
    metadataCreates += 1;
    return { id: "metadata_asset" };
  };

  delete require.cache[require.resolve("../routes/assets")];
  delete require.cache[require.resolve("../routes/referenceAssets")];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    void res;
    req.currentUser = { id: "user_1", role: "designer" };
    next();
  });
  app.use("/api/tasks/:taskId/assets", require("../routes/assets"));
  app.use("/api/reference-assets", require("../routes/referenceAssets"));
  app.use((error, req, res, next) => {
    void next;
    res.status(error.status || 500).json({ code: error.code, message: error.message });
  });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const taskUpload = multipartRequest([
      { name: "first.png", buffer: ONE_PIXEL_PNG },
      { name: "second.png", buffer: ONE_PIXEL_PNG }
    ], { type: "reference_layout", sortOrder: "4" });
    const taskResponse = await fetch(`${baseUrl}/api/tasks/task_1/assets/upload`, {
      method: "POST",
      headers: { "Content-Type": taskUpload.contentType },
      body: taskUpload.body
    });
    const taskResponseText = await taskResponse.text();
    assert.equal(taskResponse.status, 201, taskResponseText);
    const taskBody = JSON.parse(taskResponseText);
    assert.deepEqual(taskBody.data.assets.map((asset) => asset.id), ["asset_1", "asset_2"]);
    assert.equal(taskBody.data.asset.id, "asset_1");
    assert.equal(maxActive, 1, "task uploads must persist sequentially");
    assert.deepEqual(taskCalls.map((call) => call.sortOrder), [4, 5]);

    const referenceUpload = multipartRequest([{ name: "reference.png", buffer: ONE_PIXEL_PNG }]);
    const referenceResponse = await fetch(`${baseUrl}/api/reference-assets/upload`, {
      method: "POST",
      headers: { "Content-Type": referenceUpload.contentType },
      body: referenceUpload.body
    });
    assert.equal(referenceResponse.status, 201);
    const referenceBody = await referenceResponse.json();
    assert.deepEqual(referenceBody.data.assets.map((asset) => asset.id), ["reference_1"]);

    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const metadataResponse = await fetch(`${baseUrl}/api/tasks/task_1/assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "existing", objectKey: "frame/tasks/task_1/sources/existing.png" })
      });
      assert.equal(metadataResponse.status, 400);
      assert.equal(metadataCreates, 0, "production public metadata requests must not reach the record writer");
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    storedImageService.persistTaskUpload = originalTaskPersist;
    storedImageService.persistReferenceUpload = originalReferencePersist;
    assetService.createAsset = originalCreateAsset;
  }
}

async function main() {
  try {
    await validationCases();
    await persistenceCases();
    await immutableObjectCases();
    await rollbackCases();
    await internalIdCases();
    await routeCases();
    console.log(JSON.stringify({ ok: true, cases: 23 }, null, 2));
  } finally {
    await fs.promises.rm(testStorageDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
